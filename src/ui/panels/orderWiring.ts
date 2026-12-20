import {
  addGroupOrder,
  moveGroupOrder,
  removeGroupOrder,
  updateGroupOrder,
} from '../../sim/fleet/groups';
import type { GroupActionResult } from '../../sim/fleet/groups';
import { findTruckMirror } from '../../sim/fleet/state';
import type { VehicleState } from '../../sim/fleet/types';
import {
  addPlanOrder,
  copyRouteOrders,
  findRouteGroup,
  getEffectiveOrders,
  getEffectiveOrdersForVehicle,
  getRouteConditionalOrders,
  getRoutePlan,
  movePlanOrder,
  reconcileOrderIndex,
  reconcileRouteConditionalOrders,
  removePlanOrder,
  updatePlanOrder,
  validateRoutePlan,
} from '../../sim/routes/plans';
import type { OrderInput, PlanEditResult, RoutePlan } from '../../sim/routes/plans';
import { conditionalOrderEditorRows } from '../../sim/fleet/conditionalOrders';
import type {
  ConditionalEditorRow,
  ConditionalOrderProgram,
} from '../../sim/fleet/conditionalOrders';
import { setRouteConditionalOrders } from '../../sim/routes/plans';
import type { OrderLoadRule, Route, RouteGroup, RouteOrder } from '../../sim/routes/types';
import type { Simulation } from '../../sim/simulation';
import { collectFleetDepots } from './buyVehicle';
import type { LoadCondition, TruckOrder } from '../../sim/types';
import {
  OrderEditorPanel,
  type OrderAddRequest,
  type OrderConditionalRequest,
  type OrderEditorInput,
  type OrderEditorOutcome,
  type OrderEditorStopOption,
  type OrderMoveRequest,
  type OrderRemoveRequest,
  type OrderUpdateRequest,
} from './orderEditor';

// UI-022 live wiring for the full order editor (UI-003) in the live fleet HUD.
//
// The editor opens when the player selects a vehicle (fleet manager row, or a vehicle with a
// route) or a route (route manager row). It reads the effective live plan of that route: the
// group shared orders when the route belongs to a sharing group, otherwise the route's own
// orders. Every edit runs a live route plan action from FLT-003 (sim/routes/plans.ts), or the
// live group order action from FLT-005 (sim/fleet/groups.ts) for shared orders, and commits the
// result to the live game state. A refused edit returns the validation error to the editor so
// the panel shows it and keeps the old plan.
//
// The legacy single truck mirror route also exists in the fleet. Its edits are mirrored back to
// state.truck.orders so the legacy single-truck order list keeps working. The legacy truck only
// knows the load and full rules, so other rules are refused with a clear message on that route.

export interface OrderWiringHost {
  readonly sim: Simulation;
  // Short toast text, usually hud.toast.
  readonly notify?: (text: string, kind?: 'info' | 'error') => void;
  // Selected vehicle in the live fleet panel, or null.
  readonly getSelectedVehicleId?: () => number | null;
  // Selected route in the live route panel, or null.
  readonly getSelectedRouteId?: () => number | null;
  // Called after a live order edit changed a route, so other panels can refresh.
  readonly onEdited?: (routeId: number) => void;
}

export type OrderWiringSource = 'route' | 'vehicle';

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function firstError(errors: readonly string[] | undefined, fallback: string): string {
  if (Array.isArray(errors)) {
    const found = errors.find((item) => typeof item === 'string' && item.trim() !== '');
    if (found) return found;
  }
  return fallback;
}

function routeOrderInput(order: RouteOrder): OrderInput {
  const input: OrderInput = {
    id: order.id,
    stopId: order.stopId,
    tile: { x: order.tile.x, y: order.tile.y },
    load: order.load,
    status: order.status,
    ghostTicks: order.ghostTicks,
    waitTicks: order.waitTicks,
    cargoId: order.cargoId,
  };
  if (order.target === 'depot') input.target = 'depot';
  return input;
}

function rulePatch(rule: OrderUpdateRequest['rule']): {
  load: OrderLoadRule;
  waitTicks: number;
  cargoId: string | null;
} {
  return { load: rule.load, waitTicks: rule.waitTicks, cargoId: rule.cargoId };
}

// The legacy single truck holds only the load and full rules, with no wait ticks and cargo filter.
function legacyTruckLoad(order: RouteOrder): LoadCondition | null {
  if (!order || order.waitTicks !== 0 || order.cargoId !== null) return null;
  if (order.load === 'load' || order.load === 'full') return order.load;
  return null;
}

export class OrderWiringController {
  readonly editor: OrderEditorPanel;

  private readonly host: OrderWiringHost;
  private readonly sim: Simulation;
  private root: HTMLElement | null = null;
  private activePanel: 'fleet' | 'routes' | null = null;
  private routeId: number | null = null;
  private source: OrderWiringSource | null = null;
  private lastRouteSelection: number | null = null;
  private lastVehicleSelection: number | null = null;

  constructor(host: OrderWiringHost) {
    if (!host || !host.sim) throw new TypeError('Order wiring needs a simulation.');
    this.host = host;
    this.sim = host.sim;
    this.editor = new OrderEditorPanel({
      onAddOrder: (request) => this.addOrder(request),
      onRemoveOrder: (request) => this.removeOrder(request),
      onMoveOrder: (request) => this.moveOrder(request),
      onUpdateOrder: (request) => this.updateOrder(request),
      onUpdateConditional: (request) => this.updateConditional(request),
    });
  }

  // --- Host root and HUD panel visibility ---

  // Attach the persistent editor root inside the HUD panel host.
  attach(root: HTMLElement): void {
    if (!root || typeof root.replaceChildren !== 'function') {
      throw new TypeError('Order wiring needs a root element.');
    }
    if (this.root && this.root !== root) {
      this.editor.unmount();
      this.root.replaceChildren();
    }
    this.root = root;
    this.render();
  }

  detach(): void {
    this.editor.unmount();
    if (this.root) this.root.replaceChildren();
    this.root = null;
  }

  // The shell tells us which panel is open. The editor shows on the fleet and route panels.
  setActivePanel(panelId: string | null): void {
    this.activePanel = panelId === 'fleet' || panelId === 'routes' ? panelId : null;
    this.render();
  }

  activePanelId(): 'fleet' | 'routes' | null {
    return this.activePanel;
  }

  getCurrentRouteId(): number | null {
    return this.routeId;
  }

  getSource(): OrderWiringSource | null {
    return this.source;
  }

  // --- FLT-030 conditional orders ---

  // Conditional program attached to the open route, or null when none is set.
  getConditionalOrders(): ConditionalOrderProgram | null {
    const route = this.routeId === null ? null : this.findRoute(this.routeId);
    return route ? getRouteConditionalOrders(route) : null;
  }

  // Attach or clear (null) the conditional program of the open route. The rules resolve in the
  // live order flow: the fleet state machine evaluates them when a vehicle advances order.
  setConditionalOrders(program: unknown): OrderEditorOutcome {
    const route = this.routeId === null ? null : this.findRoute(this.routeId);
    if (!route) return { ok: false, error: 'No route is open.' };
    if (this.sharedGroup(route)) {
      return {
        ok: false,
        error: 'Conditional orders apply to the route plan; a sharing group uses shared orders.',
      };
    }
    const result = setRouteConditionalOrders(route, route.orders, program);
    if (!result.ok) {
      return { ok: false, error: firstError(result.errors, 'Conditional orders are not valid.') };
    }
    this.afterEdit();
    return { ok: true };
  }

  // Display rows for the open route's conditional program (empty when none is set).
  conditionalOrderRows(): ConditionalEditorRow[] {
    const program = this.getConditionalOrders();
    if (!program) return [];
    try {
      return conditionalOrderEditorRows(program);
    } catch {
      return [];
    }
  }

  // --- Selection tracking (called once per frame from the live HUD loop) ---

  // Opens the editor when the live vehicle or route selection changes, and closes it when the
  // selection that opened it is cleared.
  sync(): void {
    const routeSelection = this.selectedRouteId();
    const vehicleSelection = this.selectedVehicleId();
    if (routeSelection !== this.lastRouteSelection) {
      this.lastRouteSelection = routeSelection;
      if (routeSelection !== null) this.open(routeSelection, 'route');
      else if (this.source === 'route') this.close();
    }
    if (vehicleSelection !== this.lastVehicleSelection) {
      this.lastVehicleSelection = vehicleSelection;
      if (vehicleSelection !== null) this.openVehicle(vehicleSelection);
      else if (this.source === 'vehicle') this.close();
    }
  }

  // Open the editor for a route (for example from the route manager or the fleet open-orders action).
  openRoute(routeId: number): boolean {
    return this.open(routeId, 'route');
  }

  // Open the editor for the route of a selected vehicle.
  openVehicle(vehicleId: number): boolean {
    const vehicle = this.findVehicle(vehicleId);
    if (!vehicle) {
      this.notify(`Unknown vehicle: ${vehicleId}.`, 'error');
      return false;
    }
    if (vehicle.routeId === null) {
      this.close();
      this.notify(`${vehicle.name} has no route yet. Assign one in the Fleet panel.`, 'info');
      return false;
    }
    if (this.findRoute(vehicle.routeId) === null) {
      this.close();
      this.notify(`Unknown route: ${vehicle.routeId}.`, 'error');
      return false;
    }
    this.routeId = vehicle.routeId;
    this.source = 'vehicle';
    this.render();
    return true;
  }

  close(): void {
    this.routeId = null;
    this.source = null;
    this.render();
  }

  // New game or save load: drop the selection and hide the editor. Edits live in the game state.
  reset(): void {
    this.routeId = null;
    this.source = null;
    this.activePanel = null;
    this.lastRouteSelection = null;
    this.lastVehicleSelection = null;
    if (this.root) {
      this.editor.unmount();
      this.root.replaceChildren();
      this.setHidden(this.root, true);
    }
  }

  // --- Rendering ---

  private open(routeId: number, source: OrderWiringSource): boolean {
    if (typeof routeId !== 'number' || !Number.isInteger(routeId) || routeId <= 0) return false;
    const route = this.findRoute(routeId);
    if (!route) {
      this.close();
      this.notify(`Unknown route: ${routeId}.`, 'error');
      return false;
    }
    this.routeId = route.id;
    this.source = source;
    this.render();
    return true;
  }

  private render(): void {
    const root = this.root;
    if (!root) return;
    if (this.activePanel === null) {
      this.editor.unmount();
      root.replaceChildren();
      this.setHidden(root, true);
      return;
    }
    this.setHidden(root, false);
    const route = this.routeId === null ? null : this.findRoute(this.routeId);
    if (this.routeId !== null && !route) {
      // The route was removed from the live game state.
      this.routeId = null;
      this.source = null;
    }
    if (!route) {
      this.editor.unmount();
      this.renderHint(root);
      return;
    }
    this.editor.mount(root);
    this.editor.update(this.editorInput(route));
    this.renderConditionalSummary(root);
  }

  // FLT-030: show the conditional rules the live order flow resolves for this route.
  private renderConditionalSummary(root: HTMLElement): void {
    const doc = root.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.createElement !== 'function') return;
    const rows = this.conditionalOrderRows();
    const note = doc.createElement('p');
    note.className = 'order-wiring-conditional hud-shell-hint';
    note.textContent =
      rows.length === 0
        ? 'Conditional orders: none.'
        : `Conditional orders: ${rows.map((row) => row.label).join(' | ')}`;
    root.append(note);
  }

  private renderHint(root: HTMLElement): void {
    root.replaceChildren();
    const doc = root.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.createElement !== 'function') return;
    const hint = doc.createElement('p');
    hint.className = 'order-wiring-hint hud-shell-hint';
    hint.textContent = 'Select a vehicle or route to edit its orders.';
    root.append(hint);
  }

  private setHidden(root: HTMLElement, hidden: boolean): void {
    const list = root.classList;
    if (!list) return;
    if (hidden) {
      if (typeof list.add === 'function') list.add('hidden');
    } else if (typeof list.remove === 'function') {
      list.remove('hidden');
    }
  }

  private editorInput(route: Route): OrderEditorInput {
    const plan: RoutePlan = {
      id: route.id,
      name: route.name,
      transport: route.transport,
      groupId: route.groupId,
      orders: getEffectiveOrders(route, this.sim.fleet.groups),
    };
    return {
      route: plan,
      stops: this.stopOptions(),
      depots: this.depotOptions(),
      includeTransfer: true,
      conditionalOrders: this.sharedGroup(route) ? null : getRouteConditionalOrders(route),
      allocateOrderId: () => this.sim.state.nextId++,
    };
  }

  // Live stops the player can add to a route: the stations of the game, with readable names.
  private stopOptions(): OrderEditorStopOption[] {
    const stations = Array.isArray(this.sim.state.stations) ? this.sim.state.stations : [];
    return stations.map((station) => ({
      id: station.id,
      name: this.sim.stationName(station),
      tile: { x: station.tile.x, y: station.tile.y },
    }));
  }

  // Depot targets the player can add: every live depot of a transport kind.
  private depotOptions(): OrderEditorStopOption[] {
    const labels: Record<string, string> = {
      road_depot: 'Road depot',
      rail_depot: 'Rail depot',
      boatyard: 'Boatyard',
      hangar: 'Hangar',
    };
    return collectFleetDepots(this.sim.state).map((depot) => ({
      id: depot.id,
      name: `${labels[depot.kind] ?? 'Depot'} (${depot.tile.x},${depot.tile.y})`,
      tile: { x: depot.tile.x, y: depot.tile.y },
    }));
  }

  // --- Lookups ---

  private findRoute(routeId: number): Route | null {
    const routes = this.sim.fleet.routes;
    return Array.isArray(routes) ? (routes.find((route) => route.id === routeId) ?? null) : null;
  }

  private findVehicle(vehicleId: number): VehicleState | null {
    const vehicles = this.sim.fleet.vehicles;
    return Array.isArray(vehicles) ? (vehicles.find((vehicle) => vehicle.id === vehicleId) ?? null) : null;
  }

  private selectedRouteId(): number | null {
    const value = this.host.getSelectedRouteId ? this.host.getSelectedRouteId() : null;
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
  }

  private selectedVehicleId(): number | null {
    const value = this.host.getSelectedVehicleId ? this.host.getSelectedVehicleId() : null;
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
  }

  private notify(text: string, kind: 'info' | 'error' = 'info'): void {
    if (this.host.notify) this.host.notify(text, kind);
  }

  private sharedGroup(route: Route): RouteGroup | null {
    const group = findRouteGroup(route, this.sim.fleet.groups);
    return group && group.sharedOrders !== null ? group : null;
  }

  // --- Live order actions ---

  private addOrder(request: OrderAddRequest): OrderEditorOutcome {
    const route = this.findRoute(request.routeId);
    if (!route) return { ok: false, error: `Unknown route: ${request.routeId}.` };
    const input = routeOrderInput(request.order);
    if (request.order.target === 'depot') {
      const depotError = this.checkDepot(request.order.stopId);
      if (depotError) return { ok: false, error: depotError };
    }
    const group = this.sharedGroup(route);
    if (group) {
      const result = addGroupOrder(this.sim.fleet, group.id, input, request.index, () =>
        this.sim.state.nextId++,
      );
      return this.commitGroupEdit(result, 'Add order failed.');
    }
    const stopError = request.order.target === 'depot' ? null : this.checkStop(request.order.stopId);
    if (stopError) return { ok: false, error: stopError };
    let result: PlanEditResult;
    try {
      result = addPlanOrder(getRoutePlan(route), input, request.index, () => this.sim.state.nextId++);
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
    return this.commitPlanEdit(route, result, 'Add order failed.');
  }

  private removeOrder(request: OrderRemoveRequest): OrderEditorOutcome {
    const route = this.findRoute(request.routeId);
    if (!route) return { ok: false, error: `Unknown route: ${request.routeId}.` };
    const group = this.sharedGroup(route);
    if (group) {
      return this.commitGroupEdit(
        removeGroupOrder(this.sim.fleet, group.id, request.index),
        'Remove order failed.',
      );
    }
    let result: PlanEditResult;
    try {
      result = removePlanOrder(getRoutePlan(route), request.index);
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
    return this.commitPlanEdit(route, result, 'Remove order failed.');
  }

  private moveOrder(request: OrderMoveRequest): OrderEditorOutcome {
    const route = this.findRoute(request.routeId);
    if (!route) return { ok: false, error: `Unknown route: ${request.routeId}.` };
    const group = this.sharedGroup(route);
    if (group) {
      return this.commitGroupEdit(
        moveGroupOrder(this.sim.fleet, group.id, request.fromIndex, request.toIndex),
        'Move order failed.',
      );
    }
    let result: PlanEditResult;
    try {
      result = movePlanOrder(getRoutePlan(route), request.fromIndex, request.toIndex);
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
    return this.commitPlanEdit(route, result, 'Move order failed.');
  }

  private updateOrder(request: OrderUpdateRequest): OrderEditorOutcome {
    const route = this.findRoute(request.routeId);
    if (!route) return { ok: false, error: `Unknown route: ${request.routeId}.` };
    // The complete validated rule goes to the live plan, so wait ticks and the cargo filter
    // default the same way the editor shows them.
    const patch = rulePatch(request.rule);
    const group = this.sharedGroup(route);
    if (group) {
      return this.commitGroupEdit(
        updateGroupOrder(this.sim.fleet, group.id, request.index, patch),
        'Update order failed.',
      );
    }
    let result: PlanEditResult;
    try {
      result = updatePlanOrder(getRoutePlan(route), request.index, patch);
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
    return this.commitPlanEdit(route, result, 'Update order failed.');
  }

  // FLT-034: save the conditional program authored in the order editor. The program lives on
  // the live route (plain JSON) and round-trips through the game save with the route.
  private updateConditional(request: OrderConditionalRequest): OrderEditorOutcome {
    const route = this.findRoute(request.routeId);
    if (!route) return { ok: false, error: `Unknown route: ${request.routeId}.` };
    if (this.sharedGroup(route)) {
      return {
        ok: false,
        error: 'Conditional orders apply to the route plan; a sharing group uses shared orders.',
      };
    }
    const result = setRouteConditionalOrders(route, route.orders, request.program);
    if (!result.ok) {
      return { ok: false, error: firstError(result.errors, 'Conditional orders are not valid.') };
    }
    this.afterEdit();
    return { ok: true };
  }

  private commitGroupEdit(result: GroupActionResult, fallback: string): OrderEditorOutcome {
    if (!result.ok) return { ok: false, error: firstError(result.errors, fallback) };
    this.afterEdit();
    return { ok: true };
  }

  private commitPlanEdit(route: Route, result: PlanEditResult, fallback: string): OrderEditorOutcome {
    if (!result.ok) return { ok: false, error: firstError(result.errors, fallback) };
    const previousOrders = copyRouteOrders(route.orders);
    const nextOrders = copyRouteOrders(result.plan.orders);
    const check = validateRoutePlan({ ...route, orders: nextOrders });
    if (!check.ok) {
      return { ok: false, error: firstError(check.errors, 'Route plan is not valid.') };
    }
    // The legacy single truck mirror keeps its own order list. Refuse rules it cannot hold
    // before the live route changes, so both lists always match.
    const truckOrders = this.legacyTruckOrdersFor(route, nextOrders);
    if (typeof truckOrders === 'string') return { ok: false, error: truckOrders };

    route.orders = nextOrders;
    // Conditional rules follow their order by id and are dropped when that order is removed.
    const conditional = getRouteConditionalOrders(route);
    if (conditional) {
      const nextConditional = reconcileRouteConditionalOrders(conditional, previousOrders, nextOrders);
      if (nextConditional) setRouteConditionalOrders(route, nextOrders, nextConditional);
      else delete (route as unknown as { conditionalOrders?: unknown }).conditionalOrders;
    }
    // The legacy truck mirror must change first: reading the live fleet syncs the mirror route
    // from state.truck.orders, so both lists change before any fleet access.
    if (truckOrders !== null) {
      const truck = this.sim.state.truck;
      if (truck) {
        truck.orders = truckOrders;
        truck.currentOrder = reconcileOrderIndex(previousOrders, route.orders, truck.currentOrder);
      }
    }
    this.reconcileRouteVehicles(route, previousOrders);
    this.afterEdit();
    return { ok: true };
  }

  // Truck order list for the legacy single truck mirror route, or an error when a rule does not
  // fit the legacy list, or null when this route is not the mirror route.
  private legacyTruckOrdersFor(route: Route, nextOrders: readonly RouteOrder[]): TruckOrder[] | string | null {
    if (!this.sim.state.truck) return null;
    if (this.truckMirrorRouteId() !== route.id) return null;
    const mapped: TruckOrder[] = [];
    for (const order of nextOrders) {
      if (order.target === 'depot') {
        return 'The single truck does not support depot orders.';
      }
      const load = legacyTruckLoad(order);
      if (load === null) {
        return 'The single truck supports only Load if available and Full load orders.';
      }
      mapped.push({
        id: order.id,
        stopId: order.stopId,
        tile: { x: order.tile.x, y: order.tile.y },
        load,
        status: order.status,
        ghostTicks: order.ghostTicks,
      });
    }
    return mapped;
  }

  private truckMirrorRouteId(): number | null {
    const mirror = findTruckMirror(this.sim.state);
    return mirror && mirror.routeId !== null ? mirror.routeId : null;
  }

  // Keep vehicles on the edited route pointing at the same order after the list changed.
  private reconcileRouteVehicles(route: Route, previousOrders: readonly RouteOrder[]): void {
    const fleet = this.sim.fleet;
    for (const vehicle of fleet.vehicles) {
      if (vehicle.routeId !== route.id) continue;
      const nextOrders = getEffectiveOrdersForVehicle(route, vehicle, fleet.groups);
      const nextIndex = reconcileOrderIndex(previousOrders, nextOrders, vehicle.currentOrder);
      if (vehicle.currentOrder !== nextIndex) vehicle.currentOrder = nextIndex;
    }
  }

  private checkStop(stopId: number): string | null {
    if (typeof stopId !== 'number' || !Number.isInteger(stopId) || stopId <= 0) {
      return `Unknown stop: ${String(stopId)}.`;
    }
    const stations = Array.isArray(this.sim.state.stations) ? this.sim.state.stations : [];
    if (stations.some((station) => station.id === stopId)) return null;
    return `Unknown stop: ${stopId}.`;
  }

  private checkDepot(depotId: number): string | null {
    if (typeof depotId !== 'number' || !Number.isInteger(depotId) || depotId <= 0) {
      return `Unknown depot: ${String(depotId)}.`;
    }
    if (collectFleetDepots(this.sim.state).some((depot) => depot.id === depotId)) return null;
    return `Unknown depot: ${depotId}.`;
  }

  private afterEdit(): void {
    if (this.routeId !== null && this.host.onEdited) this.host.onEdited(this.routeId);
  }
}
