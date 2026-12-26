import {
  addGroupOrder,
  moveGroupOrder,
  removeGroupOrder,
  updateGroupOrder,
} from '../../sim/fleet/groups';
import type { GroupActionResult } from '../../sim/fleet/groups';
import { findTruckMirror, getLiveTruckView } from '../../sim/fleet/state';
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
import {
  applyTemplateToGroupOrders,
  applyTemplateToRoutePlan,
  copyRouteTemplate,
  editTemplateInList,
  saveRouteTemplate,
} from '../../sim/routes/templates';
import type { RouteTemplate } from '../../sim/routes/templates';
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
// the live truck view's order list so the legacy single-truck order list keeps working. The legacy
// truck only knows the load and full rules, so other rules are refused with a clear message on
// that route.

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

export interface TemplateActionResult {
  readonly ok: boolean;
  readonly error?: string;
  readonly templateId?: number;
}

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
  private templates: RouteTemplate[] = [];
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

  // --- UI-061 route templates ---

  // Copies of the saved route templates, newest last.
  getTemplates(): RouteTemplate[] {
    return this.templates.map(copyRouteTemplate);
  }

  // Save a route's own orders as a reusable template. The template gets the next free id and a
  // default name from the route when none is given.
  saveRouteAsTemplate(routeId: number, name?: string): TemplateActionResult {
    const route = this.findRoute(routeId);
    if (!route) return { ok: false, error: `Unknown route: ${routeId}.` };
    const id = this.templates.reduce((max, template) => Math.max(max, template.id), 0) + 1;
    const trimmed = typeof name === 'string' ? name.trim() : '';
    const baseName = trimmed.length > 0 ? trimmed : `${route.name} template`;
    // A sharing route follows its group's shared orders; save those effective orders, not the
    // stale copy on route.orders.
    const sharedRoute: Route | null = this.sharedGroup(route)
      ? { ...route, orders: getEffectiveOrders(route, this.sim.fleet.groups) }
      : null;
    const result = saveRouteTemplate(sharedRoute ?? route, { id, name: baseName.slice(0, 80) });
    if (!result.ok) {
      return { ok: false, error: firstError(result.errors, 'Save template failed.') };
    }
    this.templates.push(result.template);
    this.notify(`Saved route template ${result.template.name}.`, 'info');
    this.render();
    return { ok: true, templateId: result.template.id };
  }

  saveCurrentRouteAsTemplate(name?: string): TemplateActionResult {
    if (this.routeId === null) return { ok: false, error: 'No route is open.' };
    return this.saveRouteAsTemplate(this.routeId, name);
  }

  applyTemplateToCurrentRoute(templateId: number): TemplateActionResult {
    if (this.routeId === null) return { ok: false, error: 'No route is open.' };
    return this.applyTemplateToRoute(templateId, this.routeId);
  }

  // Replace a route's own orders with fresh copies of a template's orders. Routes that use
  // shared group orders are refused so the group order list stays the single source of truth.
  applyTemplateToRoute(templateId: number, routeId: number): TemplateActionResult {
    const template = this.findTemplate(templateId);
    if (!template) return { ok: false, error: `Unknown route template: ${templateId}.` };
    const route = this.findRoute(routeId);
    if (!route) return { ok: false, error: `Unknown route: ${routeId}.` };
    if (this.sharedGroup(route)) {
      return {
        ok: false,
        error: 'This route uses shared group orders. Apply the template to the group instead.',
      };
    }
    // Check legacy truck rules before allocating ids so a refused apply changes nothing.
    const previewOrders: RouteOrder[] = template.orders.map((order, index) => ({
      id: index + 1,
      stopId: order.stopId,
      tile: { x: order.tile.x, y: order.tile.y },
      load: order.load,
      status: 'active',
      ghostTicks: 0,
      waitTicks: order.waitTicks,
      cargoId: order.cargoId,
    }));
    const previewTruck = this.legacyTruckOrdersFor(route, previewOrders);
    if (typeof previewTruck === 'string') return { ok: false, error: previewTruck };
    const result = applyTemplateToRoutePlan(template, route, {
      allocateId: () => this.sim.state.nextId++,
    });
    if (!result.ok) {
      return { ok: false, error: firstError(result.errors, 'Apply template failed.') };
    }
    const committed = this.applyRouteOrders(route, copyRouteOrders(result.route.orders), false);
    if (!committed.ok) return { ok: false, error: committed.error };
    if (this.host.onEdited) this.host.onEdited(route.id);
    this.render();
    this.notify(`Applied template ${template.name} to ${route.name}.`, 'info');
    return { ok: true, templateId: template.id };
  }

  // Apply a template as an existing group's shared orders. Every member route follows the new
  // shared orders and member vehicles keep a valid order index.
  applyTemplateToGroup(templateId: number, groupId: number): TemplateActionResult {
    const template = this.findTemplate(templateId);
    if (!template) return { ok: false, error: `Unknown route template: ${templateId}.` };
    const groups = Array.isArray(this.sim.fleet.groups) ? this.sim.fleet.groups : [];
    const group = groups.find((entry) => entry.id === groupId);
    if (!group) return { ok: false, error: `Unknown route group: ${groupId}.` };
    const previousShared = group.sharedOrders === null ? null : copyRouteOrders(group.sharedOrders);
    const result = applyTemplateToGroupOrders(template, group, {
      allocateId: () => this.sim.state.nextId++,
    });
    if (!result.ok) {
      return { ok: false, error: firstError(result.errors, 'Apply template failed.') };
    }
    const nextOrders = result.group.sharedOrders;
    if (nextOrders === null) return { ok: false, error: 'Group shared orders are missing.' };
    const beforeByVehicle = new Map<number, RouteOrder[]>();
    for (const vehicle of this.sim.fleet.vehicles) {
      if (vehicle.routeId === null) continue;
      const route = this.findRoute(vehicle.routeId);
      if (!route) continue;
      const vehicleGroupId = (vehicle as { groupId?: number | null }).groupId ?? null;
      const member =
        group.routeIds.includes(route.id) ||
        group.vehicleIds.includes(vehicle.id) ||
        vehicleGroupId === group.id;
      if (!member) continue;
      beforeByVehicle.set(vehicle.id, copyRouteOrders(previousShared ?? route.orders));
    }
    group.sharedOrders = copyRouteOrders(nextOrders);
    for (const [vehicleId, previousOrders] of beforeByVehicle) {
      const vehicle = this.sim.fleet.vehicles.find((entry) => entry.id === vehicleId);
      if (!vehicle || vehicle.routeId === null) continue;
      const route = this.findRoute(vehicle.routeId);
      if (!route) continue;
      const vehicleGroupId = (vehicle as { groupId?: number | null }).groupId ?? null;
      const plannedOrders =
        vehicleGroupId === group.id ? nextOrders : getEffectiveOrders(route, groups);
      const nextIndex = reconcileOrderIndex(previousOrders, plannedOrders, vehicle.currentOrder);
      if (vehicle.currentOrder !== nextIndex) vehicle.currentOrder = nextIndex;
    }
    const editedRouteId =
      this.routeId !== null && group.routeIds.includes(this.routeId)
        ? this.routeId
        : (group.routeIds[0] ?? null);
    if (editedRouteId !== null && this.host.onEdited) this.host.onEdited(editedRouteId);
    this.render();
    this.notify(`Applied template ${template.name} to group ${group.name}.`, 'info');
    return { ok: true, templateId: template.id };
  }

  editTemplate(templateId: number, patch: unknown): TemplateActionResult {
    const result = editTemplateInList(this.templates, templateId, patch);
    if (!result.ok) {
      return { ok: false, error: firstError(result.errors, 'Edit template failed.') };
    }
    const index = this.templates.findIndex((template) => template.id === templateId);
    if (index !== -1) this.templates[index] = result.template;
    this.notify(`Edited route template ${result.template.name}.`, 'info');
    this.render();
    return { ok: true, templateId };
  }

  deleteTemplate(templateId: number): TemplateActionResult {
    const index = this.templates.findIndex((template) => template.id === templateId);
    if (index === -1) return { ok: false, error: `Unknown route template: ${templateId}.` };
    const [removed] = this.templates.splice(index, 1);
    this.notify(`Deleted route template ${removed?.name ?? templateId}.`, 'info');
    this.render();
    return { ok: true, templateId };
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
      this.renderTemplateSection(root);
      return;
    }
    this.editor.mount(root);
    this.editor.update(this.editorInput(route));
    this.renderConditionalSummary(root);
    this.renderTemplateSection(root);
  }

  // UI-061: list saved route templates in the order panel with apply and save actions.
  private renderTemplateSection(root: HTMLElement): void {
    const doc = root.ownerDocument ?? (typeof document !== 'undefined' ? document : null);
    if (!doc || typeof doc.createElement !== 'function') return;
    const section = doc.createElement('div');
    section.className = 'order-templates';
    const title = doc.createElement('h4');
    title.className = 'order-templates-title';
    title.textContent = `Route templates (${this.templates.length})`;
    section.append(title);
    if (this.templates.length === 0) {
      const empty = doc.createElement('p');
      empty.className = 'order-templates-empty';
      empty.textContent = 'No saved route templates.';
      section.append(empty);
    } else {
      for (const template of this.templates) {
        const row = doc.createElement('div');
        row.className = 'order-template';
        row.dataset.templateId = String(template.id);
        const name = doc.createElement('span');
        name.className = 'order-template-name';
        name.textContent = template.name;
        const apply = doc.createElement('button');
        apply.type = 'button';
        apply.className = 'order-template-apply';
        apply.textContent = 'Apply';
        apply.title = `Apply template ${template.name} to this route`;
        apply.addEventListener('click', () => {
          const outcome = this.applyTemplateToCurrentRoute(template.id);
          if (!outcome.ok && outcome.error) this.notify(outcome.error, 'error');
        });
        row.append(name, apply);
        section.append(row);
      }
    }
    const save = doc.createElement('button');
    save.type = 'button';
    save.className = 'order-template-save';
    save.textContent = 'Save current route as template';
    save.disabled = this.routeId === null;
    save.addEventListener('click', () => {
      const outcome = this.saveCurrentRouteAsTemplate();
      if (!outcome.ok && outcome.error) this.notify(outcome.error, 'error');
    });
    section.append(save);
    root.append(section);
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

  private findTemplate(templateId: number): RouteTemplate | null {
    if (!Number.isInteger(templateId) || templateId <= 0) return null;
    return this.templates.find((template) => template.id === templateId) ?? null;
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
    return this.applyRouteOrders(route, copyRouteOrders(result.plan.orders));
  }

  // Validate and commit a replacement order list for one route's own plan: legacy truck mirror,
  // conditional rules, vehicle order indexes and the host edit callback. The legacy truck mirror
  // must change first: reading the live fleet syncs the mirror route from the live truck view's
  // orders, so both lists change before any fleet access.
  private applyRouteOrders(
    route: Route,
    nextOrders: RouteOrder[],
    notifyHost = true,
  ): { ok: true } | { ok: false; error: string } {
    const previousOrders = copyRouteOrders(route.orders);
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
    if (truckOrders !== null) {
      const truck = getLiveTruckView(this.sim.state);
      if (truck) {
        truck.orders = truckOrders;
        truck.currentOrder = reconcileOrderIndex(previousOrders, route.orders, truck.currentOrder);
      }
    }
    this.reconcileRouteVehicles(route, previousOrders);
    if (notifyHost) this.afterEdit();
    return { ok: true };
  }

  // Truck order list for the legacy single truck mirror route, or an error when a rule does not
  // fit the legacy list, or null when this route is not the mirror route.
  private legacyTruckOrdersFor(route: Route, nextOrders: readonly RouteOrder[]): TruckOrder[] | string | null {
    if (!getLiveTruckView(this.sim.state)) return null;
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
