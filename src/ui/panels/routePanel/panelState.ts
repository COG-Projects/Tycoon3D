import type { VehicleState } from '../../../sim/fleet/types';
import type { RouteManagerSource } from '../../../sim/routes/manager';
import type { Route, RouteGroup } from '../../../sim/routes/types';
import type {
  RoutePanelActions,
  RoutePanelInput,
  RoutePanelMessage,
  RoutePanelOutcome,
  RoutePanelView,
} from './types';
import {
  describe,
  isColor,
  isPositiveInt,
  isRecord,
  validateInput,
} from './view';

// Shared state, lifecycle, selection, group edits, shared orders and events for the UI-005 panel.

export abstract class RoutePanelBase {
  readonly id = 'routePanel';

  protected readonly actions: RoutePanelActions;
  protected root: HTMLElement | null = null;
  protected source: RouteManagerSource | null = null;
  protected selectedRouteId: number | null = null;
  protected selectedGroupId: number | null = null;
  protected view: RoutePanelView | null = null;
  protected message: RoutePanelMessage | null = null;
  protected newGroupName = '';
  protected readonly shareChoices = new Map<number, number>();

  constructor(actions: RoutePanelActions = {}) {
    this.actions = { ...actions };
  }

  mount(root: HTMLElement): void {
    if (!root || typeof root.addEventListener !== 'function') {
      throw new TypeError('Route panel needs a root element.');
    }
    if (this.root === root) {
      this.render();
      return;
    }
    if (this.root) {
      this.root.removeEventListener('click', this.onClick);
      this.root.removeEventListener('change', this.onChange);
      this.root.removeEventListener('input', this.onChange);
      this.root.replaceChildren();
    }
    this.root = root;
    root.addEventListener('click', this.onClick);
    root.addEventListener('change', this.onChange);
    root.addEventListener('input', this.onChange);
    this.render();
  }

  unmount(): void {
    if (this.root) {
      this.root.removeEventListener('click', this.onClick);
      this.root.removeEventListener('change', this.onChange);
      this.root.removeEventListener('input', this.onChange);
      this.root.replaceChildren();
    }
    this.root = null;
  }

  // New source state (and optional selection) from the game. The panel reads the state and
  // never changes it.
  update(input: RoutePanelInput): void {
    const valid = validateInput(input);
    this.source = valid.source;
    if (valid.selectedRouteId !== undefined) this.selectedRouteId = valid.selectedRouteId;
    if (valid.selectedGroupId !== undefined) this.selectedGroupId = valid.selectedGroupId;
    this.message = null;
    this.render();
    if (this.view) {
      if (this.selectedRouteId !== null && this.view.selectedRouteId === null) {
        this.selectedRouteId = null;
      }
      if (this.selectedGroupId !== null && this.view.selectedGroupId === null) {
        this.selectedGroupId = null;
      }
    }
  }

  getView(): RoutePanelView | null {
    return this.view;
  }

  getMessage(): RoutePanelMessage | null {
    return this.message ? { ...this.message, errors: [...this.message.errors] } : null;
  }

  getSelectedRouteId(): number | null {
    return this.selectedRouteId;
  }

  getSelectedGroupId(): number | null {
    return this.selectedGroupId;
  }

  getNewGroupName(): string {
    return this.newGroupName;
  }

  // --- Selection ---

  selectRoute(routeId: unknown): boolean {
    if (!this.source) {
      this.fail(['Route panel has no routes.']);
      return false;
    }
    const id = typeof routeId === 'number' ? routeId : Number(routeId);
    const exists = (this.source.routes as readonly Route[]).some((route) => route.id === id);
    if (!isPositiveInt(id) || !exists) {
      this.fail([`Unknown route: ${describe(routeId)}.`]);
      return false;
    }
    this.selectedRouteId = id;
    this.message = null;
    this.render();
    const callback = this.actions.onSelectRoute;
    if (typeof callback === 'function') {
      try {
        callback(id);
      } catch (error) {
        this.fail([error instanceof Error ? error.message : String(error)]);
        return false;
      }
    }
    return true;
  }

  selectGroup(groupId: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    this.selectedGroupId = group.id;
    this.message = null;
    this.render();
    const callback = this.actions.onSelectGroup;
    if (typeof callback === 'function') {
      try {
        callback(group.id);
      } catch (error) {
        this.fail([error instanceof Error ? error.message : String(error)]);
        return false;
      }
    }
    return true;
  }

  clearSelection(): void {
    this.selectedRouteId = null;
    this.selectedGroupId = null;
    this.message = null;
    this.render();
  }

  // --- Group lifecycle ---

  // Create a group with the typed name (or the given name). Trims the name before the callback.
  createGroup(name?: unknown): boolean {
    if (!this.source) {
      this.fail(['Route panel has no routes.']);
      return false;
    }
    const raw = name === undefined ? this.newGroupName : name;
    if (typeof raw !== 'string' || raw.trim().length === 0) {
      this.fail(['Group name must be a non-empty string.']);
      return false;
    }
    const trimmed = raw.trim();
    const callback = this.actions.onCreateGroup;
    if (typeof callback !== 'function') {
      this.fail(['No create group action is connected.']);
      return false;
    }
    const outcome = this.call('Create group failed.', () => callback({ name: trimmed }));
    if (outcome === null) return false;
    this.newGroupName = '';
    this.message = null;
    if (outcome && typeof outcome.groupId === 'number') this.selectedGroupId = outcome.groupId;
    this.render();
    return true;
  }

  setNewGroupName(name: string): void {
    this.newGroupName = name;
  }

  // Rename a group, or set its color with color === undefined. Other fields stay unchanged.
  editGroup(groupId: unknown, edit: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    if (!isRecord(edit)) {
      this.fail(['Group edit must be an object.']);
      return false;
    }
    const patch: { name?: string; color?: number | null } = {};
    if (edit.name !== undefined) {
      if (typeof edit.name !== 'string' || edit.name.trim().length === 0) {
        this.fail(['Group name must be a non-empty string.']);
        return false;
      }
      patch.name = edit.name.trim();
    }
    if (edit.color !== undefined) {
      if (edit.color !== null && !isColor(edit.color)) {
        this.fail(['Group color must be an integer from 0 to 16777215 or null.']);
        return false;
      }
      patch.color = edit.color as number | null;
    }
    if (patch.name === undefined && patch.color === undefined) {
      this.fail(['Group edit needs a name or a color.']);
      return false;
    }
    const callback = this.actions.onEditGroup;
    if (typeof callback !== 'function') {
      this.fail(['No edit group action is connected.']);
      return false;
    }
    if (this.call('Edit group failed.', () => callback(group.id, patch)) === null) {
      return false;
    }
    this.message = null;
    this.render();
    return true;
  }

  renameGroup(groupId: unknown, name: unknown): boolean {
    return this.editGroup(groupId, { name });
  }

  setGroupColor(groupId: unknown, color: unknown): boolean {
    if (color === '') return this.editGroup(groupId, { color: null });
    if (color === null || color === undefined) return this.editGroup(groupId, { color: null });
    const value = typeof color === 'number' ? color : Number(color);
    if (!isColor(value)) {
      this.fail(['Group color must be an integer from 0 to 16777215 or null.']);
      return false;
    }
    return this.editGroup(groupId, { color: value });
  }

  removeGroup(groupId: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    const callback = this.actions.onRemoveGroup;
    if (typeof callback !== 'function') {
      this.fail(['No remove group action is connected.']);
      return false;
    }
    if (this.call('Remove group failed.', () => callback(group.id)) === null) {
      return false;
    }
    this.message = null;
    if (this.selectedGroupId === group.id) this.selectedGroupId = null;
    this.shareChoices.delete(group.id);
    this.render();
    return true;
  }

  // --- Membership ---

  addRouteToGroup(groupId: unknown, routeId: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    const route = this.findRoute(routeId);
    if (!route) {
      this.fail([`Unknown route: ${describe(routeId)}.`]);
      return false;
    }
    if (group.routeIds.includes(route.id)) {
      this.fail([`Route ${route.id} is already in group ${group.id}.`]);
      return false;
    }
    const callback = this.actions.onAddRouteToGroup;
    if (typeof callback !== 'function') {
      this.fail(['No add route action is connected.']);
      return false;
    }
    if (
      this.call('Add route failed.', () => callback(group.id, route.id)) === null
    ) {
      return false;
    }
    this.message = null;
    this.render();
    return true;
  }

  removeRouteFromGroup(groupId: unknown, routeId: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    const id = typeof routeId === 'number' ? routeId : Number(routeId);
    if (!isPositiveInt(id) || !group.routeIds.includes(id)) {
      this.fail([`Route ${describe(routeId)} is not in group ${group.id}.`]);
      return false;
    }
    const callback = this.actions.onRemoveRouteFromGroup;
    if (typeof callback !== 'function') {
      this.fail(['No remove route action is connected.']);
      return false;
    }
    if (
      this.call('Remove route failed.', () => callback(group.id, id)) === null
    ) {
      return false;
    }
    this.message = null;
    this.render();
    return true;
  }

  addVehicleToGroup(groupId: unknown, vehicleId: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    const vehicle = this.findVehicle(vehicleId);
    if (!vehicle) {
      this.fail([`Unknown vehicle: ${describe(vehicleId)}.`]);
      return false;
    }
    if (group.vehicleIds.includes(vehicle.id)) {
      this.fail([`Vehicle ${vehicle.id} is already in group ${group.id}.`]);
      return false;
    }
    const callback = this.actions.onAddVehicleToGroup;
    if (typeof callback !== 'function') {
      this.fail(['No add vehicle action is connected.']);
      return false;
    }
    if (
      this.call('Add vehicle failed.', () => callback(group.id, vehicle.id)) === null
    ) {
      return false;
    }
    this.message = null;
    this.render();
    return true;
  }

  removeVehicleFromGroup(groupId: unknown, vehicleId: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    const id = typeof vehicleId === 'number' ? vehicleId : Number(vehicleId);
    if (!isPositiveInt(id) || !group.vehicleIds.includes(id)) {
      this.fail([`Vehicle ${describe(vehicleId)} is not in group ${group.id}.`]);
      return false;
    }
    const callback = this.actions.onRemoveVehicleFromGroup;
    if (typeof callback !== 'function') {
      this.fail(['No remove vehicle action is connected.']);
      return false;
    }
    if (
      this.call('Remove vehicle failed.', () => callback(group.id, id)) === null
    ) {
      return false;
    }
    this.message = null;
    this.render();
    return true;
  }

  // --- Shared orders ---

  // Start shared orders on a group from one route's orders. Uses the route picked in the
  // share source select, or the first member route with orders, or the first route.
  shareOrders(groupId: unknown, routeId?: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    if (group.sharedOrders !== null) {
      this.fail([`Group ${group.id} already shares orders.`]);
      return false;
    }
    let target: number | null;
    if (routeId !== undefined && routeId !== null && routeId !== '') {
      const route = this.findRoute(routeId);
      if (!route) {
        this.fail([`Unknown route: ${describe(routeId)}.`]);
        return false;
      }
      target = route.id;
    } else {
      const chosen = this.shareChoices.get(group.id);
      const member = group.routeIds.find((id) => this.findRoute(id) !== null);
      target =
        chosen !== undefined && this.findRoute(chosen) !== null
          ? chosen
          : (member ?? this.firstRouteId());
    }
    if (target === null) {
      this.fail(['No route available to copy orders from.']);
      return false;
    }
    const callback = this.actions.onShareOrders;
    if (typeof callback !== 'function') {
      this.fail(['No share orders action is connected.']);
      return false;
    }
    if (
      this.call('Share orders failed.', () => callback(group.id, target)) === null
    ) {
      return false;
    }
    this.message = null;
    this.shareChoices.delete(group.id);
    this.render();
    return true;
  }

  chooseShareSource(groupId: unknown, routeId: unknown): void {
    const group = this.findGroup(groupId);
    if (!group) return;
    const id = typeof routeId === 'number' ? routeId : Number(routeId);
    if (isPositiveInt(id)) this.shareChoices.set(group.id, id);
  }

  stopSharing(groupId: unknown): boolean {
    const group = this.findGroup(groupId);
    if (!group) {
      this.fail([`Unknown group: ${describe(groupId)}.`]);
      return false;
    }
    if (group.sharedOrders === null) {
      this.fail([`Group ${group.id} does not share orders.`]);
      return false;
    }
    const callback = this.actions.onStopSharing;
    if (typeof callback !== 'function') {
      this.fail(['No stop sharing action is connected.']);
      return false;
    }
    if (this.call('Stop sharing failed.', () => callback(group.id)) === null) {
      return false;
    }
    this.message = null;
    this.render();
    return true;
  }

  // --- Internal helpers ---

  protected findGroup(groupId: unknown): RouteGroup | null {
    const groups = (this.source?.groups ?? []) as readonly RouteGroup[];
    if (typeof groupId === 'number') {
      return groups.find((group) => group.id === groupId) ?? null;
    }
    return groups.find((group) => String(group.id) === String(groupId)) ?? null;
  }

  protected findRoute(routeId: unknown): Route | null {
    const routes = (this.source?.routes ?? []) as readonly Route[];
    if (typeof routeId === 'number') {
      return routes.find((route) => route.id === routeId) ?? null;
    }
    return routes.find((route) => String(route.id) === String(routeId)) ?? null;
  }

  protected findVehicle(vehicleId: unknown): VehicleState | null {
    const vehicles = this.source?.vehicles ?? [];
    if (typeof vehicleId === 'number') {
      return vehicles.find((vehicle) => vehicle.id === vehicleId) ?? null;
    }
    return vehicles.find((vehicle) => String(vehicle.id) === String(vehicleId)) ?? null;
  }

  protected firstRouteId(): number | null {
    const routes = (this.source?.routes ?? []) as readonly Route[];
    return routes.length > 0 ? routes[0].id : null;
  }

  // Call an action callback. Returns the outcome when it succeeds, or null after showing the
  // failure message.
  protected call(
    fallback: string,
    thunk: () => RoutePanelOutcome,
  ): RoutePanelOutcome | null {
    let outcome: RoutePanelOutcome;
    try {
      outcome = thunk();
    } catch (error) {
      this.fail([error instanceof Error ? error.message : String(error)]);
      return null;
    }
    if (outcome && outcome.ok === false) {
      const text =
        typeof outcome.error === 'string' && outcome.error.trim() !== '' ? outcome.error : fallback;
      this.fail([text]);
      return null;
    }
    return outcome;
  }

  protected fail(errors: readonly string[]): void {
    const list = errors.length > 0 ? errors.map(String) : ['Route action failed.'];
    this.message = { kind: 'error', text: list.join(' '), errors: list };
    this.render();
  }

  protected readonly onClick = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;
    const button = target.closest<HTMLButtonElement>('button[data-action]');
    if (!button) return;
    if (button.disabled) return;
    const action = button.dataset.action;
    const groupId = button.dataset.groupId;
    if (action === 'select-route') this.selectRoute(button.dataset.routeId);
    else if (action === 'select-group') this.selectGroup(groupId);
    else if (action === 'create-group') this.createGroup();
    else if (action === 'remove-group') this.removeGroup(groupId);
    else if (action === 'remove-route') this.removeRouteFromGroup(groupId, button.dataset.routeId);
    else if (action === 'remove-vehicle') {
      this.removeVehicleFromGroup(groupId, button.dataset.vehicleId);
    } else if (action === 'share-orders') this.shareOrders(groupId);
    else if (action === 'stop-sharing') this.stopSharing(groupId);
    else if (action === 'clear-selection') this.clearSelection();
  };

  protected readonly onChange = (event: Event): void => {
    const target = event.target as (HTMLElement & { value?: string }) | null;
    if (!target || typeof target.dataset !== 'object' || target.dataset === null) return;
    const role = target.dataset.role;
    if (typeof role !== 'string') return;
    const value = typeof target.value === 'string' ? target.value : '';
    const groupId = target.dataset.groupId;
    if (role === 'new-group-name') {
      this.newGroupName = value;
    } else if (role === 'group-name') {
      this.renameGroup(groupId, value);
    } else if (role === 'group-color') {
      this.setGroupColor(groupId, value);
    } else if (role === 'add-route') {
      if (value !== '') this.addRouteToGroup(groupId, Number(value));
    } else if (role === 'add-vehicle') {
      if (value !== '') this.addVehicleToGroup(groupId, Number(value));
    } else if (role === 'share-route') {
      if (value !== '') this.chooseShareSource(groupId, Number(value));
    }
  };

  protected abstract render(): void;
}
